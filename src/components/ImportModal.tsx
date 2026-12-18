import React, { useState, useRef, useMemo } from 'react';
import {
  Upload,
  FileText,
  FileSpreadsheet,
  X,
  Check,
  Download,
  Database,
  ArrowRight,
  AlertCircle,
  HelpCircle,
  Hash,
  Layers,
  Loader2,
  ShieldCheck,
  Search,
} from 'lucide-react';
import {
  parseCsv,
  parseSpreadsheetFile,
  extractSheetData,
  guessColumnMapping,
  buildItemsFromCsv,
  downloadCsvFile,
  downloadXlsTemplate,
  SAMPLE_DATASETS,
  ParsedCsvData,
  CsvColumnMapping,
} from '../utils/csvParser';
import {
  CatalogMatchTargetField,
  DbfFieldMappingProfile,
  buildDefaultDbfMappingProfile,
  computeDbfMatchDiagnostics,
  createCatalogMatcher,
  matchDbfRowToCatalog,
  profileToCsvColumnMapping,
  saveDbfMappingProfile,
} from '../utils/dbfParser';
import { InventoryItem } from '../types/inventory';
import { getLocalProductsSync, previewImportSalesComparison } from '../services/localProductDb';
import { soundFx } from '../utils/audio';
import { toTitleCase } from '../utils/textUtils';

const TARGET_FIELD_OPTIONS: Array<{ value: CatalogMatchTargetField; label: string }> = [
  { value: 'sku', label: 'Primary Barcode / SKU (item.sku)' },
  { value: 'alternateBarcodes', label: 'Alternate Barcodes / Case UPC (item.alternateBarcodes)' },
  { value: 'vendorSku', label: 'Vendor Part # / Vendor SKU (item.vendorSku)' },
  { value: 'name', label: 'Exact Product Name (item.name)' },
];

export type CatalogImportMode = 'quantities_only' | 'replace' | 'merge' | 'new_session';

interface ImportModalProps {
  existingItems?: InventoryItem[];
  onImport: (
    items: InventoryItem[],
    sessionName?: string,
    replaceMode?: CatalogImportMode,
    options?: { skipUnmatched?: boolean }
  ) => void;
  onClose: () => void;
  onSwitchToQuantityUpload?: () => void;
}

export function ImportModal({
  existingItems,
  onImport,
  onClose,
  onSwitchToQuantityUpload,
}: ImportModalProps) {
  const [dragActive, setDragActive] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [parsedData, setParsedData] = useState<ParsedCsvData | null>(null);
  const [columnMapping, setColumnMapping] = useState<CsvColumnMapping | null>(null);
  const [dbfProfile, setDbfProfile] = useState<DbfFieldMappingProfile | null>(null);
  const [saveDbfMappingDefault, setSaveDbfMappingDefault] = useState<boolean>(true);
  const [importMode, setImportMode] = useState<CatalogImportMode>('quantities_only');
  const [skipUnmatchedInQtyMode, setSkipUnmatchedInQtyMode] = useState<boolean>(true);
  const [newSessionName, setNewSessionName] = useState<string>('Imported Inventory Audit');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const catalogPool = useMemo(() => {
    if (existingItems && existingItems.length > 0) return existingItems;
    return getLocalProductsSync();
  }, [existingItems]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileProcess = async (file: File) => {
    setErrorMessage(null);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';
    const allowed = ['dbf', 'xls', 'xlsx', 'xlsm', 'csv', 'tsv', 'txt'];
    if (!allowed.includes(ext)) {
      setErrorMessage(
        'Please upload a MicroBiz .dbf (PRODUCT.DBF), .xls, .xlsx, or .csv file containing product catalog data.'
      );
      return;
    }

    setIsLoading(true);
    try {
      const parsed = await parseSpreadsheetFile(file);
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        setErrorMessage(`Could not find readable product rows in "${file.name}". Please check file format.`);
        setIsLoading(false);
        return;
      }

      const defaultProfile = buildDefaultDbfMappingProfile(parsed.headers, 'product');
      const mapping =
        ext === 'dbf'
          ? profileToCsvColumnMapping(parsed.headers, defaultProfile)
          : guessColumnMapping(parsed.headers);
      setParsedData(parsed);
      setColumnMapping(mapping);
      setDbfProfile(defaultProfile);
      if (catalogPool.length === 0) {
        setImportMode('merge');
      } else if (ext === 'dbf') {
        setImportMode('quantities_only');
      }
      setNewSessionName(file.name.replace(/\.[^/.]+$/, '') + ' Audit');
      soundFx.playKeyClick();
    } catch (err: any) {
      console.error('File parsing error:', err);
      setErrorMessage(`Failed to parse file: ${err.message || 'Unknown error'}`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileProcess(e.dataTransfer.files[0]);
    }
  };

  const handleLoadSample = (sampleKey: keyof typeof SAMPLE_DATASETS) => {
    const sample = SAMPLE_DATASETS[sampleKey];
    const parsed = parseCsv(sample.csv);
    const mapping = guessColumnMapping(parsed.headers);
    const defaultProfile = buildDefaultDbfMappingProfile(parsed.headers, 'product');
    setParsedData(parsed);
    setColumnMapping(mapping);
    setDbfProfile(defaultProfile);
    setNewSessionName(sample.name);
    soundFx.playKeyClick();
  };

  const matchDiagnostics = useMemo(() => {
    if (!parsedData || !dbfProfile) return null;
    return computeDbfMatchDiagnostics(
      parsedData.headers,
      parsedData.rows,
      dbfProfile,
      catalogPool,
      4
    );
  }, [parsedData, dbfProfile, catalogPool]);

  const salesComparisonPreview = useMemo(() => {
    if (!parsedData || !columnMapping || columnMapping.skuCol < 0 || catalogPool.length === 0) {
      return null;
    }
    try {
      const builtItems = buildItemsFromCsv(parsedData, columnMapping);
      return previewImportSalesComparison(
        catalogPool,
        builtItems.map((it) => ({
          sku: it.sku,
          vendorSku: it.vendorSku,
          name: it.name,
          alternateBarcodes: it.alternateBarcodes,
          incomingQty: it.expectedQty,
          cost: it.cost,
          sellingPrice: it.sellingPrice,
        }))
      );
    } catch {
      return null;
    }
  }, [parsedData, columnMapping, catalogPool]);

  const handleConfirmImport = () => {
    if (!parsedData || !columnMapping) return;

    if (columnMapping.skuCol < 0) {
      setErrorMessage('Please select which column contains the Barcode or SKU.');
      return;
    }

    if (dbfProfile && saveDbfMappingDefault) {
      saveDbfMappingProfile(dbfProfile);
    }

    const items = buildItemsFromCsv(parsedData, columnMapping);
    if (items.length === 0) {
      setErrorMessage('No valid items found in this file with the selected column mapping.');
      return;
    }

    if (dbfProfile && catalogPool.length > 0) {
      const matcher = createCatalogMatcher(catalogPool);
      const claimedCatalogIds = new Set<string>();

      const rowMatches = items.map((item, idx) => {
        const rowIdxMatch = item.id.match(/^item_\d+_(\d+)_/);
        const origRowIdx = rowIdxMatch ? parseInt(rowIdxMatch[1], 10) : idx;
        const rawRow = parsedData.rows[origRowIdx];
        const matchRes = rawRow
          ? matchDbfRowToCatalog(rawRow, parsedData.headers, dbfProfile, matcher)
          : { matchedItem: undefined, matchedVia: null, primaryRawValue: '', fallbackRawValue: '' };
        if (matchRes.matchedItem && matchRes.matchedVia === 'primary') {
          claimedCatalogIds.add(matchRes.matchedItem.id);
        }
        return { item, matchRes };
      });

      for (const { item, matchRes } of rowMatches) {
        const matched = matchRes.matchedItem;
        if (!matched) continue;
        // Never allow a fallback match to steal a catalog item already claimed by another row
        if (matchRes.matchedVia === 'fallback' && claimedCatalogIds.has(matched.id)) {
          continue;
        }
        claimedCatalogIds.add(matched.id);
        item.sku = matched.sku;
        if (!item.caseBarcode && matched.caseBarcode) item.caseBarcode = matched.caseBarcode;
        if (!item.unitsPerCase && matched.unitsPerCase) item.unitsPerCase = matched.unitsPerCase;
        if (!item.vendorSku && matched.vendorSku) item.vendorSku = matched.vendorSku;
        if (!item.alternateBarcodes?.length && matched.alternateBarcodes?.length) {
          item.alternateBarcodes = matched.alternateBarcodes;
        }
      }
    }

    soundFx.playCountConfirmed();
    onImport(items, newSessionName, importMode, {
      skipUnmatched: importMode === 'quantities_only' ? skipUnmatchedInQtyMode : false,
    });
  };

  const handleDownloadCsvTemplate = () => {
    const templateContent = `Barcode,Case Barcode,Units per Case,Alternate Barcodes,Vendor SKU,Item Name,Category,Location,Expected Qty,Min Stock,Unit Cost,Selling Price
012345678905,10012345678902,12,"012345678906, 012345678907",VND-1001,Sample Product Alpha,Electronics,Aisle 1 - Bin 4,25,6,19.99,29.99
098765432109,"",6,"",VND-1002,Sample Product Beta,Office Supplies,Shelf A-2,50,12,4.50,7.99
112233445566,10112233445563,24,"",VND-1003,Sample Product Gamma,Warehouse Goods,Rack 3,12,4,85.00,129.00`;
    downloadCsvFile(templateContent, 'ScanCount_Inventory_Template.csv');
    soundFx.playKeyClick();
  };

  const handleDownloadExcelTemplate = () => {
    downloadXlsTemplate('ScanCount_Inventory_Template.xls');
    soundFx.playKeyClick();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm overflow-y-auto flex p-3 sm:p-4">
      <div className="my-auto mx-auto w-full max-w-3xl bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] md:max-h-[90vh] overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-white text-base">Import Products from MicroBiz (.dbf), Excel (.xls) or CSV</h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  PRODUCT.DBF &amp; .XLS Ready
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Upload your product catalog from MicroBiz for Windows (PRODUCT.DBF), Excel (.xls / .xlsx), or CSV
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {errorMessage && (
            <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          {!parsedData ? (
            /* Upload State */
            <div className="space-y-6">
              {/* Dropzone */}
              <div
                onDragEnter={handleDrag}
                onDragLeave={handleDrag}
                onDragOver={handleDrag}
                onDrop={handleDrop}
                onClick={() => !isLoading && fileInputRef.current?.click()}
                className={`border-2 border-dashed rounded-3xl p-8 sm:p-10 text-center cursor-pointer transition-all flex flex-col items-center justify-center gap-3 ${
                  dragActive
                    ? 'border-amber-400 bg-amber-500/10 scale-[1.01]'
                    : 'border-slate-700 hover:border-slate-500 bg-slate-950/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".dbf,.DBF,.xls,.xlsx,.xlsm,.csv,.tsv,.txt,application/octet-stream,application/x-dbf,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleFileProcess(e.target.files[0]);
                    }
                  }}
                />
                
                {isLoading ? (
                  <div className="flex flex-col items-center gap-2 py-4">
                    <Loader2 className="w-10 h-10 text-amber-400 animate-spin" />
                    <p className="text-sm font-semibold text-white">Reading catalog &amp; stock data...</p>
                    <p className="text-xs text-slate-400">Parsing MicroBiz / spreadsheet records and barcodes</p>
                  </div>
                ) : (
                  <>
                    <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-amber-400 flex items-center justify-center shadow-inner">
                      <FileSpreadsheet className="w-7 h-7" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-white mb-1">
                        Drag and drop your <span className="text-sky-400">PRODUCT.DBF</span>, <span className="text-amber-400">.xls</span>, <span className="text-amber-400">.xlsx</span>, or <span className="text-amber-400">.csv</span> file here, or{' '}
                        <span className="text-amber-400 underline underline-offset-2">Browse</span>
                      </p>
                      <p className="text-xs text-slate-400">
                        Natively reads MicroBiz for Windows FoxPro/dBase .DBF files, Excel workbooks, and CSV exports
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                      <span className="px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-300 font-mono text-[11px] font-semibold">
                        PRODUCT.DBF (MicroBiz POS)
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[11px] font-semibold">
                        .XLS (Excel 97-2004)
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[11px] font-semibold">
                        .XLSX (Modern Excel)
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 font-mono text-[11px] font-semibold">
                        .CSV / .TSV
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Sample Datasets & Template Download */}
              <div className="bg-slate-950/80 rounded-2xl p-4 border border-slate-800 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2 border-b border-slate-800/80">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-amber-400" />
                    <span className="text-xs font-bold text-white uppercase tracking-wider">
                      Need a Template?
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDownloadExcelTemplate}
                      className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Download Excel Template (.xls)</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCsvTemplate}
                      className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>CSV Template</span>
                    </button>
                  </div>
                </div>

                <div>
                  <span className="text-[11px] font-semibold text-slate-400 block mb-2">
                    Or Test with Built-in Demo Catalogs:
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(['retail', 'grocery', 'hardware'] as const).map((key) => {
                      const ds = SAMPLE_DATASETS[key];
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handleLoadSample(key)}
                          className="p-3 rounded-xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 text-left transition-all hover:border-amber-500/40 group cursor-pointer"
                        >
                          <h4 className="font-semibold text-xs text-white group-hover:text-amber-300 mb-1">
                            {ds.name}
                          </h4>
                          <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">
                            {ds.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Quantity Upload Switch Banner */}
              {onSwitchToQuantityUpload && (
                <div className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-950 border border-slate-800 text-xs">
                  <div className="flex items-center gap-2 text-slate-300">
                    <Hash className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      Already have products loaded and only want to <strong className="text-white">upload quantities</strong>?
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={onSwitchToQuantityUpload}
                    className="text-amber-400 font-bold hover:text-amber-300 hover:underline whitespace-nowrap ml-2 cursor-pointer flex items-center gap-1"
                  >
                    Upload Quantities Only &rarr;
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* Mapping & Preview State */
            <div className="space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-950 p-3.5 rounded-2xl border border-slate-800">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="text-xs font-mono text-white font-semibold">
                      {parsedData.rows.length} products loaded ({parsedData.headers.length} columns)
                    </span>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-0.5">
                      <span className="uppercase text-amber-300 font-bold font-mono">
                        {parsedData.fileType?.toUpperCase() || 'FILE'}
                      </span>
                      {parsedData.activeSheet && (
                        <span>• Sheet: <strong className="text-slate-300 font-mono">{parsedData.activeSheet}</strong></span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {/* Worksheet Picker if Excel has multiple sheets */}
                  {parsedData.sheetNames && parsedData.sheetNames.length > 1 && parsedData.workbook && (
                    <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-700/80 px-2.5 py-1 rounded-xl text-xs">
                      <Layers className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span className="text-[11px] text-slate-400">Sheet:</span>
                      <select
                        value={parsedData.activeSheet}
                        onChange={(e) => {
                          if (!parsedData.workbook) return;
                          try {
                            const newSheetData = extractSheetData(
                              parsedData.workbook,
                              e.target.value,
                              parsedData.fileType as any
                            );
                            const newMapping = guessColumnMapping(newSheetData.headers);
                            setParsedData(newSheetData);
                            setColumnMapping(newMapping);
                            soundFx.playKeyClick();
                          } catch (err: any) {
                            setErrorMessage(err.message);
                          }
                        }}
                        className="bg-slate-950 border border-slate-700 text-amber-300 rounded-lg px-2 py-0.5 text-xs font-semibold focus:outline-none focus:border-amber-400 cursor-pointer"
                      >
                        {parsedData.sheetNames.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setParsedData(null);
                      setColumnMapping(null);
                      setDbfProfile(null);
                    }}
                    className="text-xs text-amber-400 hover:underline px-2 py-1 rounded-lg hover:bg-slate-900 cursor-pointer"
                  >
                    Change File
                  </button>
                </div>
              </div>

              {/* Existing Product Matching (Primary Key + Fallback Field) */}
              {dbfProfile && matchDiagnostics && (
                <div className="bg-slate-950/90 p-4 rounded-2xl border border-slate-800 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Search className="w-4 h-4 text-amber-400 shrink-0" />
                      <h4 className="text-xs font-extrabold text-white uppercase tracking-wider">
                        Match Incoming Records to Existing Products (Primary + Fallback)
                      </h4>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-emerald-400 font-bold">
                      {matchDiagnostics.matchedPrimary + matchDiagnostics.matchedFallback} of{' '}
                      {matchDiagnostics.totalRows} matched ({matchDiagnostics.matchedPrimary}{' '}
                      Primary, {matchDiagnostics.matchedFallback} Fallback,{' '}
                      {matchDiagnostics.unmatchedNew} New)
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Primary Match Rule */}
                    <div className="p-3 rounded-xl bg-slate-900 border border-emerald-500/30 space-y-2">
                      <span className="text-[11px] font-extrabold text-emerald-400 uppercase tracking-wider block">
                        1. Primary Matching Field
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1">
                            Incoming Column
                          </label>
                          <select
                            value={dbfProfile.primaryMatch.dbfColumn}
                            onChange={(e) => {
                              const colName = e.target.value;
                              const colIdx = parsedData.headers.findIndex((h) => h === colName);
                              setDbfProfile({
                                ...dbfProfile,
                                primaryMatch: {
                                  ...dbfProfile.primaryMatch,
                                  dbfColumn: colName,
                                },
                                columns: {
                                  ...dbfProfile.columns,
                                  skuCol: colName,
                                },
                              });
                              if (colIdx >= 0 && columnMapping) {
                                setColumnMapping({ ...columnMapping, skuCol: colIdx });
                              }
                            }}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                          >
                            {parsedData.headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] text-slate-400 block mb-1">
                            Existing Product Field
                          </label>
                          <select
                            value={dbfProfile.primaryMatch.targetField}
                            onChange={(e) =>
                              setDbfProfile({
                                ...dbfProfile,
                                primaryMatch: {
                                  ...dbfProfile.primaryMatch,
                                  targetField: e.target.value as CatalogMatchTargetField,
                                },
                              })
                            }
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                          >
                            {TARGET_FIELD_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Fallback Match Rule */}
                    <div className="p-3 rounded-xl bg-slate-900 border border-cyan-500/25 space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(dbfProfile.fallbackMatch)}
                            onChange={(e) => {
                              if (!e.target.checked) {
                                setDbfProfile({ ...dbfProfile, fallbackMatch: null });
                              } else {
                                setDbfProfile({
                                  ...dbfProfile,
                                  fallbackMatch: {
                                    dbfColumn:
                                      parsedData.headers[1] || parsedData.headers[0] || '',
                                    targetField: 'vendorSku',
                                  },
                                });
                              }
                            }}
                            className="rounded border-slate-700 bg-slate-950 text-cyan-500"
                          />
                          <span className="text-[11px] font-extrabold text-cyan-300 uppercase tracking-wider">
                            2. Fallback Matching Field
                          </span>
                        </label>
                      </div>
                      {dbfProfile.fallbackMatch ? (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[10px] text-slate-400 block mb-1">
                              Fallback Column
                            </label>
                            <select
                              value={dbfProfile.fallbackMatch.dbfColumn}
                              onChange={(e) =>
                                setDbfProfile({
                                  ...dbfProfile,
                                  fallbackMatch: {
                                    ...dbfProfile.fallbackMatch!,
                                    dbfColumn: e.target.value,
                                  },
                                })
                              }
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-white"
                            >
                              {parsedData.headers.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="text-[10px] text-slate-400 block mb-1">
                              Existing Product Field
                            </label>
                            <select
                              value={dbfProfile.fallbackMatch.targetField}
                              onChange={(e) =>
                                setDbfProfile({
                                  ...dbfProfile,
                                  fallbackMatch: {
                                    ...dbfProfile.fallbackMatch!,
                                    targetField: e.target.value as CatalogMatchTargetField,
                                  },
                                })
                              }
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                            >
                              {TARGET_FIELD_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 pt-1">
                          Enable fallback matching to match by Vendor SKU or Product Name if the primary barcode isn&apos;t found.
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={saveDbfMappingDefault}
                        onChange={(e) => setSaveDbfMappingDefault(e.target.checked)}
                        className="rounded border-slate-700 bg-slate-900 text-amber-500"
                      />
                      <span>
                        Save my selected DBF field mapping as the default for future syncs and auto-polling
                      </span>
                    </label>
                  </div>
                </div>
              )}

              {/* Column Mapping Selectors */}
              {columnMapping && (
                <div className="bg-slate-950/70 p-4 rounded-2xl border border-slate-800 space-y-3">
                  <h4 className="text-xs font-bold text-white uppercase tracking-wider mb-2">
                    Match Data Columns
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                    {/* Barcode / SKU Column (Required) */}
                    <div>
                      <label className="text-[11px] font-semibold text-amber-400 block mb-1">
                        Barcode / SKU Column *
                      </label>
                      <select
                        value={columnMapping.skuCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, skuCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Case Barcode Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-sky-300 block mb-1">
                        Case Barcode (Optional)
                      </label>
                      <select
                        value={columnMapping.caseBarcodeCol ?? -1}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            caseBarcodeCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-sky-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Items per Case Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-amber-300 block mb-1">
                        Units / Items per Case
                      </label>
                      <select
                        value={columnMapping.unitsPerCaseCol ?? -1}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            unitsPerCaseCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Alternate Barcodes Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Alternate Barcodes (Optional)
                      </label>
                      <select
                        value={columnMapping.alternateBarcodesCol}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            alternateBarcodesCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Vendor / Supplier Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Vendor / Supplier Name
                      </label>
                      <select
                        value={columnMapping.vendorCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, vendorCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Vendor SKU Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Vendor SKU / Part #
                      </label>
                      <select
                        value={columnMapping.vendorSkuCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, vendorSkuCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Item Name Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Item Description / Name *
                      </label>
                      <select
                        value={columnMapping.nameCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, nameCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Size Column (Optional) */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Size (Optional)
                      </label>
                      <select
                        value={columnMapping.sizeCol ?? -1}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, sizeCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Expected Qty Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                        Expected / System Qty
                      </label>
                      <select
                        value={columnMapping.expectedCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, expectedCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- None (Default to 0) --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Minimum Stock / Par Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-sky-300 block mb-1">
                        Minimum Stock / Par Level
                      </label>
                      <select
                        value={columnMapping.minStockCol ?? -1}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, minStockCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-sky-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Category Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                        Category / Dept
                      </label>
                      <select
                        value={columnMapping.categoryCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, categoryCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Location Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                        Location / Bin / Aisle
                      </label>
                      <select
                        value={columnMapping.locationCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, locationCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Unit Cost Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-slate-400 block mb-1">
                        Unit Cost ($)
                      </label>
                      <select
                        value={columnMapping.costCol}
                        onChange={(e) =>
                          setColumnMapping({ ...columnMapping, costCol: parseInt(e.target.value) })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Selling Price Column */}
                    <div>
                      <label className="text-[11px] font-semibold text-emerald-400 block mb-1">
                        Selling Price ($)
                      </label>
                      <select
                        value={columnMapping.sellingPriceCol}
                        onChange={(e) =>
                          setColumnMapping({
                            ...columnMapping,
                            sellingPriceCol: parseInt(e.target.value),
                          })
                        }
                        className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-white font-medium focus:outline-none focus:border-amber-400"
                      >
                        <option value={-1}>-- Optional --</option>
                        {parsedData.headers.map((h, idx) => (
                          <option key={idx} value={idx}>
                            Column {idx + 1}: {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {/* Data Preview Table (First 4 rows) */}
              <div>
                <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">
                  Data Preview (First {Math.min(4, parsedData.rows.length)} items)
                </h4>
                <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-900 text-slate-400 font-mono">
                      <tr>
                        <th className="py-2 px-3">Barcode/SKU</th>
                        <th className="py-2 px-3">Vendor SKU</th>
                        <th className="py-2 px-3">Name</th>
                        <th className="py-2 px-3">Expected</th>
                        <th className="py-2 px-3">Location</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {parsedData.rows.slice(0, 4).map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-900/50">
                          <td className="py-2 px-3 font-mono font-bold text-amber-400">
                            {columnMapping && columnMapping.skuCol >= 0
                              ? row[columnMapping.skuCol]
                              : '-'}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300">
                            {columnMapping && columnMapping.vendorSkuCol >= 0
                              ? row[columnMapping.vendorSkuCol] || '-'
                              : '-'}
                          </td>
                          <td className="py-2 px-3 text-white truncate max-w-xs" title={columnMapping && columnMapping.nameCol >= 0 ? row[columnMapping.nameCol] : undefined}>
                            {columnMapping && columnMapping.nameCol >= 0
                              ? toTitleCase(row[columnMapping.nameCol])
                              : '-'}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300">
                            {columnMapping && columnMapping.expectedCol >= 0
                              ? row[columnMapping.expectedCol] || '0'
                              : '0'}
                          </td>
                          <td className="py-2 px-3 text-slate-400">
                            {columnMapping && columnMapping.locationCol >= 0
                              ? row[columnMapping.locationCol] || '-'
                              : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Live Import-to-Import Sales Sync Preview */}
              {salesComparisonPreview && salesComparisonPreview.matchedCount > 0 && (
                <div className="p-3.5 rounded-2xl bg-slate-950 border border-emerald-500/30 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-emerald-300">
                      Import Sales Sync Preview (Prev Import + Received − New Import)
                    </span>
                    <span className="font-mono tabular-nums font-bold text-emerald-400">
                      {salesComparisonPreview.skusWithSalesCount} SKUs Sold ·{' '}
                      {salesComparisonPreview.totalUnitsSold} Units · $
                      {salesComparisonPreview.totalRevenue.toFixed(2)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Comparing {salesComparisonPreview.matchedCount} matched products against their previous imported counts plus any stock received since the last import.
                  </p>
                </div>
              )}

              {/* Local Offline Database Persistence Badge */}
              <div className="flex items-center justify-between p-3.5 rounded-2xl bg-emerald-950/20 border border-emerald-500/30 text-xs">
                <div className="flex items-center gap-2.5 text-emerald-300">
                  <Database className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    <strong className="text-white">Local Offline Database:</strong> Products are saved directly to your device (IndexedDB + LocalStorage) for 100% offline access.
                  </span>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-mono font-bold uppercase tracking-wider">
                  Offline Ready
                </span>
              </div>

              {/* Import Options (Quantity-Only, Merge, Replace, New Session) */}
              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white uppercase tracking-wider block">
                    Import Destination &amp; Safety Mode
                  </span>
                  <span className="text-[11px] font-mono text-emerald-400 font-bold flex items-center gap-1">
                    <span>✓ Zero Overwrite Protection</span>
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer transition-colors flex flex-col justify-between ${
                      importMode === 'quantities_only'
                        ? 'border-sky-400 bg-sky-500/15 text-white shadow-sm shadow-sky-500/10'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="importMode"
                      value="quantities_only"
                      checked={importMode === 'quantities_only'}
                      onChange={() => setImportMode('quantities_only')}
                      className="hidden"
                    />
                    <div className="flex items-center justify-between mb-1">
                      <strong className="block text-sky-300 font-bold">
                        Quantity-Only Sync (PRODUCT.DBF)
                      </strong>
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-bold">
                        Recommended
                      </span>
                    </div>
                    <span>
                      Updates <strong className="text-white">only stock counts (ON_HAND)</strong> &amp; sales deltas. Never overwrites your product names, prices, costs, or categories.
                    </span>
                  </label>

                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer transition-colors flex flex-col justify-between ${
                      importMode === 'merge'
                        ? 'border-emerald-500 bg-emerald-500/10 text-white shadow-sm shadow-emerald-500/10'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="importMode"
                      value="merge"
                      checked={importMode === 'merge'}
                      onChange={() => setImportMode('merge')}
                      className="hidden"
                    />
                    <div className="flex items-center justify-between mb-1">
                      <strong className="block text-emerald-400 font-bold">Full Catalog Merge</strong>
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-bold">Catalog + Qty</span>
                    </div>
                    <span>Updates catalog fields (names, prices, categories) and expected quantities while keeping counted quantities safe.</span>
                  </label>

                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer transition-colors flex flex-col justify-between ${
                      importMode === 'new_session'
                        ? 'border-amber-400 bg-amber-500/10 text-white'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="importMode"
                      value="new_session"
                      checked={importMode === 'new_session'}
                      onChange={() => setImportMode('new_session')}
                      className="hidden"
                    />
                    <strong className="block text-amber-300 mb-1">New Audit Session</strong>
                    <span>Creates a brand-new audit session and keeps all current sessions safe.</span>
                  </label>

                  <label
                    className={`p-3 rounded-xl border text-xs cursor-pointer transition-colors flex flex-col justify-between ${
                      importMode === 'replace'
                        ? 'border-rose-400 bg-rose-500/10 text-white'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="importMode"
                      value="replace"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                      className="hidden"
                    />
                    <strong className="block text-slate-300 mb-1">Replace Active Counts</strong>
                    <span>Resets counts in the current session only. Offline catalog remains intact.</span>
                  </label>
                </div>

                {importMode === 'quantities_only' && catalogPool.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={skipUnmatchedInQtyMode}
                        onChange={(e) => setSkipUnmatchedInQtyMode(e.target.checked)}
                        className="rounded border-slate-700 bg-slate-900 text-sky-500"
                      />
                      <span>
                        Skip unmatched POS rows (only update quantities for existing products in my catalog)
                      </span>
                    </label>
                    <span className="text-[11px] font-mono text-sky-300">
                      {skipUnmatchedInQtyMode ? 'Existing Items Only' : 'Will Add Unmatched Items'}
                    </span>
                  </div>
                )}

                {importMode === 'new_session' && (
                  <div className="pt-2">
                    <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                      New Audit Session Name
                    </label>
                    <input
                      type="text"
                      value={newSessionName}
                      onChange={(e) => setNewSessionName(e.target.value)}
                      className="w-full px-3.5 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-white focus:outline-none focus:border-amber-400"
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
          >
            Cancel
          </button>

          {parsedData && (
            <button
              type="button"
              onClick={handleConfirmImport}
              className="px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shadow-lg shadow-amber-500/20 flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <Check className="w-4 h-4" />
              {importMode === 'quantities_only'
                ? `Sync Quantities (${
                    matchDiagnostics
                      ? matchDiagnostics.matchedPrimary + matchDiagnostics.matchedFallback
                      : parsedData.rows.length
                  } Matched)`
                : `Import ${parsedData.rows.length} Items & Start`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
