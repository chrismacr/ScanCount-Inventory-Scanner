import React, { useState, useEffect } from 'react';
import {
  Download,
  Cloud,
  FileSpreadsheet,
  CheckCircle2,
  Printer,
  ExternalLink,
  X,
  AlertCircle,
  Loader2,
  Share2,
  Copy,
  Check,
  RefreshCw,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { InventorySession } from '../types/inventory';
import {
  exportToCsvString,
  exportToTsvString,
  createCsvBlob,
   exportToXlsBlob,
  exportToXlsxBlob,
  downloadCsvFile,
  downloadXlsFile,
  downloadXlsxFile,
  downloadPdfFile,
  exportToPdfBlob,
  ExportScope,
  canShareExportFiles,
  shareInventoryFile,
  printInventoryReport,
  isNativeAndroidApk,
} from '../utils/csvParser';
import {
  uploadCsvToGoogleDrive,
  uploadBlobToGoogleDrive,
  DriveUploadResult,
} from '../services/googleDrive';
import {
  auth,
  googleSignIn,
  googleSignInRedirect,
  getCurrentUser,
  logout,
  hasCachedDriveToken,
  onDriveTokenChanged,
  formatGoogleAuthError,
  GoogleAuthErrorDetails,
} from '../services/auth';
import { soundFx } from '../utils/audio';
import { isSessionFinalized } from '../utils/storage';
import {
  getEffectiveCompanyName,
  getCounterName,
  buildExportedCountsFileName,
} from '../utils/branding';

interface ExportModalProps {
  session: InventorySession;
  onClose: () => void;
}

export function ExportModal({ session, onClose }: ExportModalProps) {
  const [exportFormat, setExportFormat] = useState<
    'full_audit' | 'discrepancies' | 'simple_barcode_count'
  >('full_audit');
  const [destination, setDestination] = useState<
    'local_csv' | 'local_xls' | 'google_drive' | 'print'
  >('local_xls');
  const [excelExtension, setExcelExtension] = useState<'xlsx' | 'xls'>('xlsx');
  const [driveFormat, setDriveFormat] = useState<'sheets' | 'csv' | 'xlsx'>('sheets');

  const effectiveCounter = session.counterName || getCounterName() || undefined;
  const isPosted = isSessionFinalized(session);
  const postingStatusLabel = isPosted ? 'Posted' : 'Not Posted';
  const reportItems =
    isPosted && session.postedItems && session.postedItems.length > 0
      ? session.postedItems
      : session.items;

  const [customFileName, setCustomFileName] = useState<string>(() =>
    buildExportedCountsFileName(session.counterName, session.postedAt)
  );

  // Google Drive & Auth state
  const [googleUser, setGoogleUser] = useState<any>(() => getCurrentUser());
  const [hasDriveToken, setHasDriveToken] = useState<boolean>(() => hasCachedDriveToken());
  const [isSigningIn, setIsSigningIn] = useState<boolean>(false);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadResult, setUploadResult] = useState<DriveUploadResult | null>(null);
  const [localExportSuccess, setLocalExportSuccess] = useState<{
    fileName: string;
    formatLabel: string;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [authErrorDetails, setAuthErrorDetails] = useState<GoogleAuthErrorDetails | null>(null);
  const [confirmDriveUpload, setConfirmDriveUpload] = useState<boolean>(false);
  const [copiedClipboard, setCopiedClipboard] = useState<boolean>(false);
  const [copiedDomain, setCopiedDomain] = useState<boolean>(false);
  const [supportsNativeShare] = useState<boolean>(() => canShareExportFiles());
  const [isNativeApk] = useState<boolean>(() => isNativeAndroidApk());

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setGoogleUser(user);
    });
    const unsubToken = onDriveTokenChanged((token) => {
      setHasDriveToken(Boolean(token));
    });
    return () => {
      unsubAuth();
      unsubToken();
    };
  }, []);

  const handleGoogleAuth = async (forceAccountSelect: boolean = false): Promise<boolean> => {
    setIsSigningIn(true);
    setUploadError(null);
    setAuthErrorDetails(null);
    try {
      const res = await googleSignIn(forceAccountSelect);
      if (res) {
        setGoogleUser(res.user);
        setHasDriveToken(true);
        soundFx.playCountConfirmed();
        return true;
      }
      return false;
    } catch (err: any) {
      console.error('Google Sign-in failed:', err);
      const formatted = formatGoogleAuthError(err);
      setAuthErrorDetails(formatted);
      setUploadError(formatted.message);
      return false;
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleRedirectSignIn = async () => {
    setUploadError(null);
    setAuthErrorDetails(null);
    try {
      await googleSignInRedirect();
    } catch (err: any) {
      const formatted = formatGoogleAuthError(err);
      setUploadError(formatted.message);
    }
  };

  const handleSignOut = async () => {
    await logout();
    setGoogleUser(null);
    setHasDriveToken(false);
    setConfirmDriveUpload(false);
  };

  const cleanFileName = (
    customFileName.trim() || buildExportedCountsFileName(session.counterName, session.postedAt)
  ).replace(/\.(csv|xls|xlsx|pdf)$/i, '');

  // Copy table to clipboard as TSV (ready to paste directly into Google Sheets or Excel)
  const handleCopyForSheets = async (openNewSheet: boolean = false) => {
    try {
      const tsv = exportToTsvString(reportItems, exportFormat, effectiveCounter, isPosted);
      await navigator.clipboard.writeText(tsv);
      setCopiedClipboard(true);
      soundFx.playCountConfirmed();
      setTimeout(() => setCopiedClipboard(false), 3000);
      if (openNewSheet) {
        const link = document.createElement('a');
        link.href = 'https://sheets.new';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    } catch (err) {
      console.error('Clipboard copy failed:', err);
      setUploadError('Could not copy to clipboard. Please use Download CSV or Download Excel.');
    }
  };

  // Share file via native Android / iOS OS Share Sheet (saves directly to Google Drive app, Files, Email, etc.)
  const handleNativeShareFile = async (targetType?: 'csv' | 'xlsx' | 'xls' | 'pdf') => {
    setUploadError(null);
    const typeToShare =
      targetType ||
      (destination === 'local_csv'
        ? 'csv'
        : destination === 'local_xls'
        ? excelExtension
        : destination === 'print'
        ? 'pdf'
        : driveFormat === 'csv'
        ? 'csv'
        : 'xlsx');

    let blob: Blob;
    let fullFileName: string;

    const scope: ExportScope =
      exportFormat === 'discrepancies'
        ? 'discrepancies'
        : exportFormat === 'simple_barcode_count'
        ? 'simple_barcode_count'
        : 'full_audit';

    if (typeToShare === 'pdf') {
      fullFileName = `${cleanFileName}.pdf`;
      blob = exportToPdfBlob(
        session.name,
        reportItems,
        scope,
        effectiveCounter,
        isPosted,
        session.postedAt,
        fullFileName
      );
    } else if (typeToShare === 'csv') {
      const csvContent = exportToCsvString(reportItems, exportFormat, effectiveCounter, isPosted);
      blob = createCsvBlob(csvContent);
      fullFileName = `${cleanFileName}.csv`;
    } else if (typeToShare === 'xls') {
      blob = exportToXlsBlob(
        reportItems,
        exportFormat,
        effectiveCounter,
        isPosted,
        session.postedAt
      );
      fullFileName = `${cleanFileName}.xls`;
    } else {
      blob = exportToXlsxBlob(
        reportItems,
        exportFormat,
        effectiveCounter,
        isPosted,
        session.postedAt
      );
      fullFileName = `${cleanFileName}.xlsx`;
    }

    const result = await shareInventoryFile(
      blob,
      fullFileName,
      fullFileName
    );
    if (result === 'shared') {
      soundFx.playCountConfirmed();
      setLocalExportSuccess({
        fileName: fullFileName,
        formatLabel: 'Shared via Device Share Sheet',
      });
    } else if (result === 'unsupported') {
      // Fallback to direct download if OS share isn't supported on desktop
      if (typeToShare === 'pdf') {
        downloadPdfFile(
          session.name,
          reportItems,
          fullFileName,
          scope,
          effectiveCounter,
          isPosted,
          session.postedAt
        );
      } else if (typeToShare === 'csv') {
        downloadCsvFile(
          exportToCsvString(reportItems, exportFormat, effectiveCounter, isPosted),
          fullFileName
        );
      } else if (typeToShare === 'xls') {
        downloadXlsFile(
          reportItems,
          fullFileName,
          exportFormat,
          effectiveCounter,
          isPosted,
          session.postedAt
        );
      } else {
        downloadXlsxFile(
          reportItems,
          fullFileName,
          exportFormat,
          effectiveCounter,
          isPosted,
          session.postedAt
        );
      }
      soundFx.playCountConfirmed();
      setLocalExportSuccess({
        fileName: fullFileName,
        formatLabel: 'Downloaded to Device',
      });
    }
  };

  const handleExecuteExport = async () => {
    setUploadError(null);
    setLocalExportSuccess(null);

    if (destination === 'local_xls') {
      const fileNameWithExt = `${cleanFileName}.${excelExtension}`;
      if (excelExtension === 'xlsx') {
        downloadXlsxFile(
          reportItems,
          fileNameWithExt,
          exportFormat,
          effectiveCounter,
          isPosted,
          session.postedAt
        );
      } else {
        downloadXlsFile(
          reportItems,
          fileNameWithExt,
          exportFormat,
          effectiveCounter,
          isPosted,
          session.postedAt
        );
      }
      soundFx.playCountConfirmed();
      setLocalExportSuccess({
        fileName: fileNameWithExt,
        formatLabel: `Excel Workbook (.${excelExtension.toUpperCase()})`,
      });
      return;
    }

    if (destination === 'local_csv') {
      const csvContent = exportToCsvString(reportItems, exportFormat, effectiveCounter, isPosted);
      const fileNameWithExt = `${cleanFileName}.csv`;
      downloadCsvFile(csvContent, fileNameWithExt);
      soundFx.playCountConfirmed();
      setLocalExportSuccess({
        fileName: fileNameWithExt,
        formatLabel: 'CSV Spreadsheet (.CSV)',
      });
      return;
    }

    if (destination === 'print') {
      const fileNameWithExt = `${cleanFileName}.pdf`;
      const scope: ExportScope =
        exportFormat === 'discrepancies'
          ? 'discrepancies'
          : exportFormat === 'simple_barcode_count'
          ? 'simple_barcode_count'
          : 'full_audit';

      // 1. Always trigger direct download of vector PDF report
      downloadPdfFile(
        session.name,
        reportItems,
        fileNameWithExt,
        scope,
        effectiveCounter,
        isPosted,
        session.postedAt
      );

      // 2. Also attempt print dialog (non-blocking if inside iframe sandbox)
      try {
        printInventoryReport(
          session.name,
          reportItems,
          exportFormat,
          effectiveCounter,
          isPosted,
          session.postedAt,
          fileNameWithExt
        );
      } catch (err) {
        console.warn('Silent print blocked by browser or iframe sandbox:', err);
      }

      soundFx.playCountConfirmed();
      setLocalExportSuccess({
        fileName: fileNameWithExt,
        formatLabel: 'PDF Audit Report (.PDF)',
      });
      return;
    }

    if (destination === 'google_drive') {
      if (!hasDriveToken) {
        // On the installed Android APK, Firebase WebView OAuth returns "The requested action is invalid".
        // Directly generate the spreadsheet and open the native Android Share sheet so the user can tap "Google Drive" app.
        if (isNativeApk) {
          await handleNativeShareFile(driveFormat === 'csv' ? 'csv' : 'xlsx');
          return;
        }
        const signedIn = await handleGoogleAuth(false);
        if (!signedIn) {
          return;
        }
        // Once signed in, show the confirmation prompt per Workspace guidelines
        setConfirmDriveUpload(true);
        return;
      }

      // Mandatory explicit confirmation dialog per Workspace guidelines
      if (!confirmDriveUpload) {
        setConfirmDriveUpload(true);
        return;
      }

      setIsUploading(true);
      try {
        let result: DriveUploadResult;
        if (driveFormat === 'xlsx') {
          const xlsxBlob = exportToXlsxBlob(
            reportItems,
            exportFormat,
            effectiveCounter,
            isPosted,
            session.postedAt
          );
          result = await uploadBlobToGoogleDrive(
            `${cleanFileName}.xlsx`,
            xlsxBlob,
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            false
          );
        } else {
          const csvContent = exportToCsvString(
            reportItems,
            exportFormat,
            effectiveCounter,
            isPosted
          );
          result = await uploadCsvToGoogleDrive(
            `${cleanFileName}.csv`,
            csvContent,
            driveFormat === 'sheets'
          );
        }
        setUploadResult(result);
        setConfirmDriveUpload(false);
        soundFx.playCountConfirmed();
      } catch (err: any) {
        setUploadError(err.message || 'Google Drive upload failed.');
        setConfirmDriveUpload(false);
      } finally {
        setIsUploading(false);
      }
    }
  };

  const totalItems = reportItems.length;
  const countedItems = reportItems.filter(
    (i) => i.countedQty > 0 || (i.countedQty === 0 && i.lastScannedAt)
  ).length;
  const discrepancies = reportItems.filter((i) => i.countedQty !== i.expectedQty).length;

  const activeFileExtension =
    destination === 'local_xls'
      ? `.${excelExtension}`
      : destination === 'local_csv'
      ? '.csv'
      : destination === 'google_drive'
      ? driveFormat === 'sheets'
        ? 'Google Sheet'
        : `.${driveFormat}`
      : '.pdf';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
      <div className="my-auto mx-auto w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] md:max-h-[90vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-white text-base">Export Finished Inventory</h3>
              <p className="text-xs text-slate-400">
                Download Excel (.xlsx / .xls), CSV, sync to Google Drive, or print report
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 flex-1">
          {/* Summary Audit Box + Instant Share / Copy Bar */}
          <div className="bg-slate-950 p-3.5 sm:p-4 rounded-2xl border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-semibold text-slate-400 uppercase">
                  Active Audit Session
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-extrabold uppercase border ${
                    isPosted
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                  }`}
                >
                  {postingStatusLabel}
                </span>
              </div>
              <strong className="text-sm text-white font-bold block mt-0.5">{session.name}</strong>
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono mt-1">
                <span className="text-emerald-400">
                  Counter: <strong>{effectiveCounter || 'Not Specified'}</strong>
                </span>
                <span className="text-slate-300">
                  Counted: <strong>{countedItems}/{totalItems}</strong>
                </span>
                <span className="text-amber-400">
                  Variances: <strong>{discrepancies}</strong>
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleCopyForSheets(false)}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-700 transition-colors cursor-pointer"
                title="Copy inventory table to paste directly into Google Sheets or Excel"
              >
                {copiedClipboard ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-amber-400" />
                    <span>Copy Table</span>
                  </>
                )}
              </button>

              {supportsNativeShare && (
                <button
                  type="button"
                  onClick={() => handleNativeShareFile()}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-bold flex items-center gap-1.5 border border-emerald-500/30 transition-colors cursor-pointer"
                  title="Share file directly to Google Drive app, Files, or Email on your phone"
                >
                  <Share2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Share / Drive App</span>
                </button>
              )}
            </div>
          </div>

          {/* Error Banner with Recovery Actions */}
          {uploadError && (
            <div className="p-4 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                <div className="flex-1 space-y-1">
                  <strong className="block font-bold text-rose-300">
                    Google Drive Sign-In / Upload Issue
                  </strong>
                  <p className="text-rose-200/90 leading-relaxed">{uploadError}</p>
                </div>
              </div>

              {/* Actionable workarounds if popup was blocked or domain is unauthorized */}
              <div className="pt-2 border-t border-rose-500/20 flex flex-wrap items-center gap-2">
                {authErrorDetails?.isPopupBlocked && (
                  <button
                    type="button"
                    onClick={handleRedirectSignIn}
                    className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Sign In via Redirect</span>
                  </button>
                )}

                {authErrorDetails?.isUnauthorizedDomain && authErrorDetails.currentDomain && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(authErrorDetails.currentDomain || '');
                      setCopiedDomain(true);
                      setTimeout(() => setCopiedDomain(false), 2500);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedDomain ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied {authErrorDetails.currentDomain}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Domain ({authErrorDetails.currentDomain})</span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleNativeShareFile('xlsx')}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>
                    {supportsNativeShare
                      ? 'Save to Google Drive App / Share'
                      : 'Download Excel (.xlsx) Now'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleCopyForSheets(true)}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center gap-1.5 border border-slate-700 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-amber-400" />
                  <span>Copy &amp; Open Google Sheets</span>
                </button>
              </div>
            </div>
          )}

          {/* Local Download Success Banner */}
          {localExportSuccess && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-white font-bold text-xs sm:text-sm">
                    Export Ready: {localExportSuccess.fileName}
                  </h4>
                  <p className="text-[11px] text-slate-300 mt-0.5">
                    {localExportSuccess.formatLabel} generated ({session.items.length} items). If
                    your mobile app didn&apos;t show the download bar, tap Share below.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleNativeShareFile()}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Share / Save to App</span>
                </button>
              </div>
            </div>
          )}

          {uploadResult ? (
            /* Google Drive Upload Success Banner */
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-5 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-white font-bold text-base">Exported to Google Drive!</h4>
                <p className="text-xs text-slate-300 mt-1">
                  File <strong className="text-emerald-300">{uploadResult.name}</strong> was saved
                  to your Google Drive.
                </p>
              </div>
              <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
                {uploadResult.webViewLink && (
                  <a
                    href={uploadResult.webViewLink}
                    target="_blank"
                    rel="noreferrer"
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 shadow-md"
                  >
                    Open in Google Drive
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setUploadResult(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                >
                  Export Another Copy
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Destination Selector */}
              <div>
                <label className="text-xs font-bold text-white uppercase tracking-wider block mb-2">
                  1. Choose Export Method
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {/* Excel (.xlsx / .xls) Download */}
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('local_xls');
                      setConfirmDriveUpload(false);
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between cursor-pointer ${
                      destination === 'local_xls'
                        ? 'border-emerald-400 bg-emerald-500/10 text-white shadow-md'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <FileSpreadsheet
                        className={`w-5 h-5 ${
                          destination === 'local_xls' ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      />
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                        .XLSX / .XLS
                      </span>
                    </div>
                    <div>
                      <strong className="block text-xs font-bold text-white">Excel File</strong>
                      <span className="text-[11px] text-slate-400 line-clamp-2">
                        Direct Excel workbook
                      </span>
                    </div>
                  </button>

                  {/* Local CSV Download */}
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('local_csv');
                      setConfirmDriveUpload(false);
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between cursor-pointer ${
                      destination === 'local_csv'
                        ? 'border-amber-400 bg-amber-500/10 text-white shadow-md'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <Download
                        className={`w-5 h-5 ${
                          destination === 'local_csv' ? 'text-amber-400' : 'text-slate-500'
                        }`}
                      />
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                        .CSV
                      </span>
                    </div>
                    <div>
                      <strong className="block text-xs font-bold text-white">CSV File</strong>
                      <span className="text-[11px] text-slate-400 line-clamp-2">
                        Universal spreadsheet
                      </span>
                    </div>
                  </button>

                  {/* Google Drive Option */}
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('google_drive');
                      setConfirmDriveUpload(false);
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between cursor-pointer ${
                      destination === 'google_drive'
                        ? 'border-amber-400 bg-amber-500/10 text-white shadow-md'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <Cloud
                        className={`w-5 h-5 ${
                          destination === 'google_drive' ? 'text-amber-400' : 'text-slate-500'
                        }`}
                      />
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300">
                        Cloud
                      </span>
                    </div>
                    <div>
                      <strong className="block text-xs font-bold text-white">Google Drive</strong>
                      <span className="text-[11px] text-slate-400 line-clamp-2">
                        Save to Drive / Sheets
                      </span>
                    </div>
                  </button>

                  {/* Print / PDF Report */}
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('print');
                      setConfirmDriveUpload(false);
                    }}
                    className={`p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between cursor-pointer ${
                      destination === 'print'
                        ? 'border-amber-400 bg-amber-500/10 text-white shadow-md'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <Printer
                        className={`w-5 h-5 ${
                          destination === 'print' ? 'text-amber-400' : 'text-slate-500'
                        }`}
                      />
                      <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                        PDF
                      </span>
                    </div>
                    <div>
                      <strong className="block text-xs font-bold text-white">Print / PDF</strong>
                      <span className="text-[11px] text-slate-400 line-clamp-2">
                        Audit sign-off sheet
                      </span>
                    </div>
                  </button>
                </div>
              </div>

              {/* Excel Format Sub-Selector (.xlsx vs .xls) */}
              {destination === 'local_xls' && (
                <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div>
                    <span className="text-xs font-bold text-white block">
                      Excel Workbook Format
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Choose modern .XLSX (recommended) or legacy .XLS (Excel 97-2004)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800 self-start sm:self-auto">
                    <button
                      type="button"
                      onClick={() => setExcelExtension('xlsx')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                        excelExtension === 'xlsx'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Modern (.xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={() => setExcelExtension('xls')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                        excelExtension === 'xls'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Legacy (.xls)
                    </button>
                  </div>
                </div>
              )}

              {/* Google Drive Account Connection Panel */}
              {destination === 'google_drive' && (
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white uppercase tracking-wider">
                      Google Drive Connection
                    </span>
                    {hasDriveToken ? (
                      <span className="text-[11px] text-emerald-400 flex items-center gap-1 font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Ready to Upload
                      </span>
                    ) : googleUser ? (
                      <span className="text-[11px] text-amber-400 flex items-center gap-1 font-semibold">
                        Signed in as {googleUser.email || googleUser.displayName} (Click Authorize)
                      </span>
                    ) : null}
                  </div>

                  {!hasDriveToken ? (
                    <div className="py-1 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                      <p className="text-xs text-slate-400">
                        {isNativeApk
                          ? 'On the Android app, tap "Save to Google Drive App" to send this spreadsheet directly to Google Drive on your phone without browser login.'
                          : googleUser
                          ? 'Grant Google Drive file permission for this session to upload directly to your Drive.'
                          : 'Sign in with Google to save your inventory count directly into your Google Drive.'}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isNativeApk && (
                          <button
                            type="button"
                            onClick={() =>
                              handleNativeShareFile(driveFormat === 'csv' ? 'csv' : 'xlsx')
                            }
                            className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 shadow-md transition-colors shrink-0 cursor-pointer"
                          >
                            <Share2 className="w-4 h-4" />
                            <span>Save to Google Drive App</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleGoogleAuth(false)}
                          disabled={isSigningIn}
                          className="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs flex items-center justify-center gap-2 shadow-md transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
                        >
                          {isSigningIn ? (
                            <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                          ) : (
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
                          )}
                          <span>
                            {googleUser ? 'Authorize Google Drive' : 'Sign in with Google'}
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between text-xs pt-1">
                      <div className="flex items-center gap-2">
                        {googleUser?.photoURL ? (
                          <img
                            src={googleUser.photoURL}
                            alt=""
                            className="w-6 h-6 rounded-full"
                          />
                        ) : (
                          <div className="w-6 h-6 rounded-full bg-amber-500 text-slate-950 font-bold flex items-center justify-center text-[10px]">
                            {googleUser?.displayName?.[0] || 'G'}
                          </div>
                        )}
                        <span className="text-slate-200 font-medium truncate max-w-xs">
                          {googleUser?.displayName || googleUser?.email || 'Google Account'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => handleGoogleAuth(true)}
                          className="text-[11px] text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
                        >
                          Switch Account
                        </button>
                        <button
                          type="button"
                          onClick={handleSignOut}
                          className="text-[11px] text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                        >
                          Disconnect
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Drive Format Selection */}
                  <div className="pt-2.5 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs text-slate-300 font-medium">
                      Save in Google Drive as:
                    </span>
                    <div className="flex items-center gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800 self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setDriveFormat('sheets')}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                          driveFormat === 'sheets'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Google Sheet
                      </button>
                      <button
                        type="button"
                        onClick={() => setDriveFormat('xlsx')}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                          driveFormat === 'xlsx'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Excel (.xlsx)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDriveFormat('csv')}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                          driveFormat === 'csv'
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        CSV (.csv)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Report Content Selection */}
              <div>
                <label className="text-xs font-bold text-white uppercase tracking-wider block mb-2">
                  2. Report Content
                </label>
                <div className="space-y-2">
                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer flex items-center justify-between transition-colors ${
                      exportFormat === 'full_audit'
                        ? 'border-amber-400 bg-amber-500/10 text-white'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="radio"
                        name="exportFormat"
                        value="full_audit"
                        checked={exportFormat === 'full_audit'}
                        onChange={() => setExportFormat('full_audit')}
                        className="text-amber-500"
                      />
                      <div>
                        <strong className="block text-slate-200 font-bold">
                          Full Inventory Audit Sheet
                        </strong>
                        <span className="text-[11px] text-slate-400">
                          All items, Barcode, Vendor SKU, expected, counted, variance, unit costs &amp; notes
                        </span>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-slate-400 shrink-0 ml-2">
                      {session.items.length} rows
                    </span>
                  </label>

                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer flex items-center justify-between transition-colors ${
                      exportFormat === 'discrepancies'
                        ? 'border-amber-400 bg-amber-500/10 text-white'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="radio"
                        name="exportFormat"
                        value="discrepancies"
                        checked={exportFormat === 'discrepancies'}
                        onChange={() => setExportFormat('discrepancies')}
                        className="text-amber-500"
                      />
                      <div>
                        <strong className="block text-slate-200 font-bold">
                          Discrepancies Only (Over &amp; Under)
                        </strong>
                        <span className="text-[11px] text-slate-400">
                          Only products with variances between physical count and expected stock
                        </span>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-amber-400 shrink-0 font-bold ml-2">
                      {discrepancies} rows
                    </span>
                  </label>

                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer flex items-center justify-between transition-colors ${
                      exportFormat === 'simple_barcode_count'
                        ? 'border-amber-400 bg-amber-500/10 text-white'
                        : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="radio"
                        name="exportFormat"
                        value="simple_barcode_count"
                        checked={exportFormat === 'simple_barcode_count'}
                        onChange={() => setExportFormat('simple_barcode_count')}
                        className="text-amber-500"
                      />
                      <div>
                        <strong className="block text-slate-200 font-bold">
                          Simple Barcode, Vendor SKU &amp; Count (POS Import)
                        </strong>
                        <span className="text-[11px] text-slate-400">
                          Streamlined columns ready for Shopify, Lightspeed, Square, or ERP imports
                        </span>
                      </div>
                    </div>
                    <span className="text-xs font-mono text-slate-400 shrink-0 ml-2">
                      {session.items.length} rows
                    </span>
                  </label>
                </div>
              </div>

              {/* Filename Customizer */}
              <div>
                <label className="text-xs font-semibold text-slate-400 block mb-1">
                  3. File Name
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={customFileName}
                    onChange={(e) => setCustomFileName(e.target.value)}
                    className="flex-1 px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs font-mono text-white focus:outline-none focus:border-amber-400"
                  />
                  <span className="text-xs font-mono text-slate-400 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800">
                    {activeFileExtension}
                  </span>
                </div>
              </div>

              {/* Explicit User Confirmation for Google Drive Upload per Workspace Guidelines */}
              {confirmDriveUpload && destination === 'google_drive' && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Cloud className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-white uppercase">
                        Confirm Google Drive Upload
                      </h4>
                      <p className="text-xs text-slate-300 mt-1">
                        Create and upload{' '}
                        <strong>
                          &quot;{cleanFileName}
                          {driveFormat === 'sheets' ? ' (Google Sheet)' : `.${driveFormat}`}&quot;
                        </strong>{' '}
                        ({session.items.length} inventory items) to your Google Drive account?
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDriveUpload(false)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleExecuteExport}
                      disabled={isUploading}
                      className="px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold flex items-center gap-1.5 shadow cursor-pointer"
                    >
                      {isUploading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Confirm &amp; Upload
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 sm:px-6 py-4 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
          >
            Close
          </button>

          {!uploadResult && !confirmDriveUpload && (
            <div className="flex items-center gap-2">
              {supportsNativeShare &&
                (destination === 'local_xls' ||
                  destination === 'local_csv' ||
                  destination === 'google_drive' ||
                  destination === 'print') && (
                  <button
                    type="button"
                    onClick={() => handleNativeShareFile()}
                    className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                    title="Open phone Share Sheet to save directly to Google Drive app or Files"
                  >
                    <Share2 className="w-4 h-4 text-emerald-400" />
                    <span className="hidden sm:inline">Share to App</span>
                  </button>
                )}

              <button
                type="button"
                onClick={handleExecuteExport}
                disabled={isUploading || isSigningIn}
                className="px-5 sm:px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/25 flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
              >
                {isUploading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Uploading to Drive...</span>
                  </>
                ) : isSigningIn ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Connecting Google...</span>
                  </>
                ) : destination === 'google_drive' ? (
                  <>
                    <Cloud className="w-4 h-4" />
                    <span>
                      {hasDriveToken
                        ? 'Export to Google Drive'
                        : isNativeApk
                        ? 'Save to Google Drive App'
                        : 'Sign In & Export to Google Drive'}
                    </span>
                  </>
                ) : destination === 'local_xls' ? (
                  <>
                    <FileSpreadsheet className="w-4 h-4" />
                    <span>Download Excel (.{excelExtension})</span>
                  </>
                ) : destination === 'local_csv' ? (
                  <>
                    <Download className="w-4 h-4" />
                    <span>Download CSV (.csv)</span>
                  </>
                ) : (
                  <>
                    <Printer className="w-4 h-4" />
                    <span>Print / Save as PDF</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
